# -*- coding: utf-8 -*-
"""
A series of basic values jinja2 templates may want to look up
We can change this to a more reliable config file later or make a table in the database
"""

from dataclasses import dataclass

@dataclass
class TemplateDefaults():
    """
    simple housing for default lookup items
    """
    SITE : str = "Kansas City National Security Campus"
    PROJECT_REP : str = "Dakota Even"
    PROJECT_EMAIL : str = "deven@kcnsc.doe.gov"

    def _get_val(self, attr):
        return getattr(self, attr)
